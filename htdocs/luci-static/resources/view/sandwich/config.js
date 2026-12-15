'use strict';
'require view';
'require form';
'require uci';
'require ui';

return view.extend({
	load: function() { return Promise.all([uci.load('luci'), ui.menu.load()]); },
	render: function(data) {
		var map = this.map = new form.Map('luci', _('Sandwich Config'), _('Customise the appearance of LuCI. Settings are saved on this router and apply across browsers.'));
		var section = map.section(form.NamedSection, 'sandwich', 'theme');
		section.addremove = false;
		var option = section.option(form.ListValue, 'palette', _('Colour theme'));
		[['eucalyptus', _('Eucalyptus')], ['ocean', _('Ocean')], ['clay', _('Clay')], ['ochre', _('Ochre')],
		 ['plum', _('Plum')], ['rose', _('Rose')], ['slate', _('Slate')], ['graphite', _('Graphite')]].forEach(function(pair) { option.value(pair[0], pair[1]); });
		option.default = 'eucalyptus'; option.rmempty = false;
		option = section.option(form.ListValue, 'icons', _('Icon style'));
		[['lucide', _('Lucide')], ['tabler', _('Tabler Icons')], ['heroicons', _('Heroicons')]].forEach(function(pair) { option.value(pair[0], pair[1]); });
		option.default = 'lucide'; option.rmempty = false;
		option = section.option(form.Value, 'scale', _('UI scale (%)'), _('Scale the whole interface from 75% to 150%. Default: 100%.'));
		option.datatype = 'range(75,150)'; option.default = '100'; option.rmempty = false;
		option.validate = function(section, value) { return /^\d+$/.test(value) && +value >= 75 && +value <= 150 ? true : _('Enter a whole number between 75 and 150.'); };
		option = section.option(form.MultiValue, 'expanded', _('Navigation expanded by default'), _('The group containing the current page always opens.'));
		var admin = (data[1].children || {}).admin;
		ui.menu.getChildren(admin || {}).forEach(function(group) {
			if (ui.menu.getChildren(group).length) option.value(group.name, _(group.title));
		});
		option.rmempty = false;
		// UCI drops empty strings; keep an explicit value for no default groups.
		option.cfgvalue = function(section) {
			var value = uci.get('luci', section, 'expanded');
			return value === '__none__' ? '' : value;
		};
		option.write = function(section, value) {
			if (Array.isArray(value)) value = value.join(' ');
			uci.set('luci', section, 'expanded', value || '__none__');
		};
		return map.render();
	},

	handleSaveApply: function() {
		return this.map.save().then(function() { ui.changes.apply(true); });
	}
});
